/**
 * Plaid, prepared and turned off. It has the same three functions as every other provider, and each one answers "not configured" until divieight has
 * Plaid's production keys and Plaid has confirmed the products. It makes no request to Plaid: nothing below is guessed at in code.
 *
 * What Plaid's public documentation says (read December 2026):
 *  - Identity Verification checks an ID document and a selfie. The person goes through Plaid's own screens (Link, or a link Plaid makes) built from a
 *    template in the Plaid Dashboard; the server starts it with POST /identity_verification/create and reads it with POST /identity_verification/get.
 *  - Monitor screens a name against sanctions and politically-exposed-person lists: POST /watchlist_screening/individual/create, and .../get.
 *
 * What it does not say, so ask Plaid before writing the calls:
 *  - whether our server may send an ID photo or a selfie the buyer already uploaded here. The documented way is Plaid's own screens, which would replace
 *    our upload and selfie steps;
 *  - whether any product covers law-enforcement lists, which the Standard names;
 *  - which products this account is approved for in production.
 */
import { IdentityProviderNotConfiguredError, type IdScanProvider, type IdScanResult, type LivenessResult, type ScreeningProvider, type ScreeningResult, type SelfieProvider } from "./types";

export const PLAID = "plaid";

const off = (what: string): never => {
  throw new IdentityProviderNotConfiguredError(`Plaid isn't configured for ${what} yet. Set this check back to "simulated", or finish the Plaid setup first.`);
};

export class PlaidIdScan implements IdScanProvider {
  readonly provider = PLAID;
  async scan(): Promise<IdScanResult> {
    return off("the ID scan");
  }
}
export class PlaidSelfie implements SelfieProvider {
  readonly provider = PLAID;
  async check(): Promise<LivenessResult> {
    return off("the selfie check");
  }
}
export class PlaidScreening implements ScreeningProvider {
  readonly provider = PLAID;
  async screen(): Promise<ScreeningResult> {
    return off("screening");
  }
}

/** The checks that Plaid can really do today. Add one here only when its calls above are written and tested. */
export const PLAID_READY: ReadonlyArray<"id_scan" | "selfie" | "screening"> = [];
