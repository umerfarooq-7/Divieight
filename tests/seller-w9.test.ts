/** Seller W-9: a seller who keeps shares (hybrid exit) files one like a buyer; the TIN is encrypted and never returned in full. */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { harness } from "./setup";
import { SELLER_W9_REQUIRED, SELLER_W9_SIGNATURE_MISMATCH, assertSellerW9ForProperty, sellerW9State, submitSellerW9 } from "@/lib/seller-w9.server";
import { decryptPii } from "@/lib/pii-crypto.server";

const SELLER = "seller-w9-1";
const HOME = "home-w9-1";
const db = () => harness.db;
const request = { ip: "1.2.3.4", userAgent: "test" };
const form = (o: Partial<{ tin: string; signedName: string }> = {}) => ({
  userId: SELLER,
  legalName: "Sam Seller",
  taxClassification: "individual",
  address: "1 Main St, Lusk, WY 82225",
  tinKind: "ssn" as const,
  tin: o.tin ?? "123-45-6789",
  signedName: o.signedName ?? "Sam Seller",
  request,
});

beforeEach(() => {
  vi.stubEnv("W9_TIN_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
  db().table("sellers").push({ id: SELLER, full_name: "Sam Seller", address: "1 Main St", exit_type: "hybrid_exit" });
  db().table("properties").push({ id: HOME, seller_id: SELLER, exit_type: "hybrid_exit" });
});
afterEach(() => vi.unstubAllEnvs());

describe("seller W-9", () => {
  it("is required for a hybrid exit and not for a full exit", async () => {
    expect((await sellerW9State(db() as never, { userId: SELLER })).required).toBe(true);
    Object.assign(db().table("sellers").find((s) => s.id === SELLER)!, { exit_type: "full_exit" });
    Object.assign(db().table("properties").find((p) => p.id === HOME)!, { exit_type: "full_exit" });
    expect((await sellerW9State(db() as never, { userId: SELLER })).required).toBe(false);
  });

  it("saves only the last four; the TIN is encrypted and bound to its row", async () => {
    const { w9 } = await submitSellerW9(db() as never, form());
    expect(w9.tin_last4).toBe("6789");
    const row = db().table("seller_w9").find((r) => r.seller_id === SELLER)!;
    expect(JSON.stringify(row)).not.toContain("123456789");
    const secret = db().table("seller_w9_tin_secrets").find((r) => r.w9_id === w9.id)!;
    expect(JSON.stringify(secret)).not.toContain("123456789");
    expect(decryptPii(secret as never, `seller_w9:${w9.id}`)).toBe("123456789");
    const audit = db().table("audit_log").find((a) => a.action_type === "seller.w9_submitted")!;
    expect(JSON.stringify(audit)).not.toContain("6789");
  });

  it("the signature must be the seller's legal name, and a bad TIN is refused without echoing it", async () => {
    await expect(submitSellerW9(db() as never, form({ signedName: "Someone Else" }))).rejects.toThrow(SELLER_W9_SIGNATURE_MISMATCH);
    const bad = await submitSellerW9(db() as never, form({ tin: "000-12-3456" })).catch((e: Error) => e.message);
    expect(bad).not.toContain("000");
    expect(db().table("seller_w9").length).toBe(0);
  });

  it("one per seller", async () => {
    await submitSellerW9(db() as never, form());
    await expect(submitSellerW9(db() as never, form())).rejects.toThrow("already on file");
  });

  it("gates a hybrid-exit home until the W-9 is on file; a full-exit home is never gated", async () => {
    await expect(assertSellerW9ForProperty(db() as never, { userId: SELLER, propertyId: HOME })).rejects.toThrow(SELLER_W9_REQUIRED);
    await submitSellerW9(db() as never, form());
    await expect(assertSellerW9ForProperty(db() as never, { userId: SELLER, propertyId: HOME })).resolves.toBeUndefined();
    db().table("properties").push({ id: "home-full", seller_id: "other", exit_type: "full_exit" });
    await expect(assertSellerW9ForProperty(db() as never, { userId: "other", propertyId: "home-full" })).resolves.toBeUndefined();
  });
});
