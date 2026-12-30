/**
 * W-9 for a seller who keeps shares (hybrid exit). Such a seller becomes a member of the property's LLC and needs a K-1, so their
 * tax ID is collected the same way a buyer's is (w9.server.ts): validated here, encrypted (AES-256-GCM) into a table no client
 * role can read, and only its last four digits ever returned. The TIN is never logged, never put in an error message and never
 * written to the audit log. A seller who sells every share (full exit) is not asked for one.
 */
import { randomUUID } from "node:crypto";
import { legalNamesMatch } from "@/lib/eligibility-declaration";
import { assertEncryptionKey, encryptPii } from "@/lib/pii-crypto.server";
import { TAX_CLASSIFICATIONS, assertOwnerIsPerson, normalizeTin, tinLast4, type TaxClassification, type TinKind } from "@/lib/w9";

type Db = { from: (t: string) => any };
export interface RequestContext {
  ip: string | null;
  userAgent: string | null;
}

export const SELLER_W9_MISSING_SCHEMA = "Database is missing the seller W-9 tables: run seller-w9.sql in Supabase.";
export const SELLER_W9_SIGNATURE_MISMATCH = "The signature must be your full legal name, exactly as it is on your account.";
export const SELLER_W9_REQUIRED = "A seller who keeps shares must complete a W-9 first.";

export interface SellerW9View {
  id: string;
  legal_name: string;
  tax_classification: TaxClassification;
  address: string;
  tin_kind: TinKind;
  tin_last4: string;
  signed_name: string;
  signed_at: string;
}

const PUBLIC_COLUMNS = "id, legal_name, tax_classification, address, tin_kind, tin_last4, signed_name, signed_at";

/** A seller keeps shares when their current intent is a hybrid exit, or any home they have listed is one. */
async function keepsShares(db: Db, userId: string, sellerExit: string | null | undefined): Promise<boolean> {
  if (sellerExit === "hybrid_exit") return true;
  const { data } = await db.from("properties").select("id").eq("seller_id", userId).eq("exit_type", "hybrid_exit").limit(1);
  return ((data ?? []) as unknown[]).length > 0;
}

/** What the seller's W-9 page and the gates need: whether one is required, the one on file (never the TIN), and the name to sign with. */
export async function sellerW9State(db: Db, params: { userId: string }): Promise<{ required: boolean; w9: SellerW9View | null; sellerName: string; address: string }> {
  const { data: seller } = await db.from("sellers").select("id, full_name, address, exit_type").eq("id", params.userId).maybeSingle();
  if (!seller) throw new Error("This step is for sellers.");
  const { data, error } = await db.from("seller_w9").select(PUBLIC_COLUMNS).eq("seller_id", params.userId).maybeSingle();
  if (error) throw new Error(SELLER_W9_MISSING_SCHEMA);
  return {
    required: await keepsShares(db, params.userId, seller.exit_type as string | null),
    w9: (data as SellerW9View | null) ?? null,
    sellerName: (seller.full_name as string | null) ?? "",
    address: (seller.address as string | null) ?? "",
  };
}

export async function submitSellerW9(
  db: Db,
  params: { userId: string; legalName: string; taxClassification: string; address: string; tinKind: TinKind; tin: string; signedName: string; request: RequestContext },
): Promise<{ w9: SellerW9View }> {
  // No key, no save: checked before anything is read or written.
  assertEncryptionKey();
  const { data: seller } = await db.from("sellers").select("id, full_name, exit_type").eq("id", params.userId).maybeSingle();
  if (!seller) throw new Error("This step is for sellers.");
  const sellerName = ((seller.full_name as string | null) ?? "").trim();
  if (!sellerName) throw new Error("Complete the identity step first: the W-9 is signed with the legal name on your account.");

  const { data: existing, error: readError } = await db.from("seller_w9").select("id").eq("seller_id", params.userId).maybeSingle();
  if (readError) throw new Error(SELLER_W9_MISSING_SCHEMA);
  if (existing) throw new Error("Your W-9 is already on file.");

  const legalName = params.legalName.trim();
  const address = params.address.trim();
  if (!legalName) throw new Error("Enter the name shown on your tax return.");
  if (!address) throw new Error("Enter your address.");
  if (!TAX_CLASSIFICATIONS.some((c) => c.value === params.taxClassification)) throw new Error("Choose a federal tax classification.");
  if (!["ssn", "itin", "ein"].includes(params.tinKind)) throw new Error("Choose the kind of tax number.");
  // A seller who keeps a share becomes an owner. One who sells every share can be a company.
  if (await keepsShares(db, params.userId, seller.exit_type as string | null)) assertOwnerIsPerson(params.taxClassification, params.tinKind);
  const tin = normalizeTin(params.tin, params.tinKind);
  const signedName = params.signedName.trim();
  if (!legalNamesMatch(signedName, sellerName)) throw new Error(SELLER_W9_SIGNATURE_MISMATCH);

  const id = randomUUID();
  const sealed = encryptPii(tin, `seller_w9:${id}`);
  // The secret first: if the W-9 row then fails, an orphan ciphertext reveals nothing and blocks nothing.
  const { error: secretError } = await db.from("seller_w9_tin_secrets").insert({ w9_id: id, seller_id: params.userId, ...sealed });
  if (secretError) throw new Error(secretError.code === "23505" ? "Your W-9 is already on file." : SELLER_W9_MISSING_SCHEMA);
  const signedAt = new Date().toISOString();
  const { error } = await db.from("seller_w9").insert({
    id,
    seller_id: params.userId,
    legal_name: legalName.slice(0, 200),
    tax_classification: params.taxClassification,
    address: address.slice(0, 500),
    tin_kind: params.tinKind,
    tin_last4: tinLast4(tin),
    signed_name: signedName,
    signed_at: signedAt,
    ip: params.request.ip,
    user_agent: params.request.userAgent,
  });
  if (error) throw new Error(error.code === "23505" ? "Your W-9 is already on file." : SELLER_W9_MISSING_SCHEMA);

  await db.from("audit_log").insert({
    actor_id: params.userId,
    actor_type: "seller",
    action_type: "seller.w9_submitted",
    entity_type: "seller",
    entity_id: params.userId,
    // No TIN, not even its last four, in the audit trail.
    metadata: { w9_id: id, tax_classification: params.taxClassification, tin_kind: params.tinKind, ip_address: params.request.ip, user_agent: params.request.userAgent },
  });
  return { w9: { id, legal_name: legalName, tax_classification: params.taxClassification as TaxClassification, address, tin_kind: params.tinKind, tin_last4: tinLast4(tin), signed_name: signedName, signed_at: signedAt } };
}

/**
 * The gate: a hybrid-exit home can't be sent for approval until the seller's W-9 is on file. Throws with the reason. A database
 * that doesn't have the tables yet is said plainly rather than letting the listing through unchecked.
 */
export async function assertSellerW9ForProperty(db: Db, params: { userId: string; propertyId: string }): Promise<void> {
  const { data: property } = await db.from("properties").select("id, seller_id, exit_type").eq("id", params.propertyId).maybeSingle();
  if (!property || property.exit_type !== "hybrid_exit") return;
  const { data, error } = await db.from("seller_w9").select("id").eq("seller_id", property.seller_id).maybeSingle();
  if (error) throw new Error(SELLER_W9_MISSING_SCHEMA);
  if (!data) throw new Error(SELLER_W9_REQUIRED);
}
